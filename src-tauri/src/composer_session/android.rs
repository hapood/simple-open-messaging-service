//! Android JNI lease adapter for the Rust ComposerSessionRuntime.
//! Kotlin presenter adapts EditText / IME facts and receives session events via lease callbacks.

use super::{
    runtime, ComposerBounds, ComposerHostEvent, ComposerNativePresentationOptions,
    ComposerSessionEvent, ComposerSnapshot, NativePresenterSink,
};
use crate::composer_codec::{voice_hold_threshold_ms, ComposerSegment, COMPOSER_POLICY};
use jni::{
    objects::{GlobalRef, JObject, JString, JValue},
    sys::{jboolean, jint, jlong},
    JNIEnv, JavaVM,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};

struct AndroidPresenterLease {
    id: u64,
    vm: JavaVM,
    callbacks: GlobalRef,
}

static LEASES: OnceLock<Mutex<HashMap<u64, Arc<AndroidPresenterLease>>>> = OnceLock::new();
static NEXT_LEASE: AtomicU64 = AtomicU64::new(1);

fn leases() -> &'static Mutex<HashMap<u64, Arc<AndroidPresenterLease>>> {
    LEASES.get_or_init(Default::default)
}

fn active_app() -> Option<&'static tauri::AppHandle> {
    crate::ANDROID_APP.get()
}

impl AndroidPresenterLease {
    fn invoke_void_json(&self, method: &str, payload: &str) {
        let Ok(mut env) = self.vm.attach_current_thread() else {
            return;
        };
        let res = env.with_local_frame(8, |env| -> jni::errors::Result<()> {
            let arg = JObject::from(env.new_string(payload)?);
            env.call_method(
                self.callbacks.as_obj(),
                method,
                "(Ljava/lang/String;)V",
                &[JValue::Object(&arg)],
            )?;
            Ok(())
        });
        if res.is_err() && env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
        }
    }
}

impl NativePresenterSink for AndroidPresenterLease {
    fn on_attach(
        &self,
        snapshot: &ComposerSnapshot,
        presentation: Option<&ComposerNativePresentationOptions>,
    ) {
        let payload = json!({
            "snapshot": snapshot,
            "presentation": presentation,
        });
        self.invoke_void_json("onAttach", &payload.to_string());
    }

    fn on_session_event(&self, event: &ComposerSessionEvent) {
        if let Ok(raw) = serde_json::to_string(event) {
            self.invoke_void_json("onSessionEvent", &raw);
        }
    }

    fn on_presentation_patch(&self, context_id: &str, patch: &Value) {
        let payload = json!({
            "contextId": context_id,
            "patch": patch,
        });
        self.invoke_void_json("onPresentationPatch", &payload.to_string());
    }

    fn on_bounds(&self, context_id: &str, bounds: &ComposerBounds) {
        let payload = json!({
            "contextId": context_id,
            "bounds": bounds,
        });
        self.invoke_void_json("onBounds", &payload.to_string());
    }

    fn on_hide(&self, context_id: &str) {
        self.invoke_void_json("onHide", context_id);
    }

    fn read_live_segments(&self, context_id: &str) -> Option<Vec<ComposerSegment>> {
        let mut env = self.vm.attach_current_thread().ok()?;
        let out = env.with_local_frame(8, |env| -> jni::errors::Result<Option<String>> {
            let ctx = JObject::from(env.new_string(context_id)?);
            let ret = env
                .call_method(
                    self.callbacks.as_obj(),
                    "readLiveSegments",
                    "(Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(&ctx)],
                )?
                .l()?;
            if ret.is_null() {
                return Ok(None);
            }
            let raw: String = env.get_string(&JString::from(ret))?.into();
            Ok(Some(raw))
        });
        match out {
            Ok(Some(json_text)) => serde_json::from_str::<Vec<ComposerSegment>>(&json_text).ok(),
            _ => {
                if env.exception_check().unwrap_or(false) {
                    let _ = env.exception_clear();
                }
                None
            }
        }
    }
}

fn is_lease_active(lease: jlong) -> bool {
    leases()
        .lock()
        .ok()
        .is_some_and(|map| map.contains_key(&(lease as u64)))
}

fn read_jstring(env: &mut JNIEnv, input: &JString) -> Result<String, String> {
    if input.is_null() {
        return Ok(String::new());
    }
    env.get_string(input)
        .map(Into::into)
        .map_err(|e| e.to_string())
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_open(
    mut env: JNIEnv,
    _: JObject,
    callbacks: JObject,
) -> jlong {
    let res = (|| -> Result<u64, String> {
        let vm = env.get_java_vm().map_err(|e| e.to_string())?;
        let global = env.new_global_ref(callbacks).map_err(|e| e.to_string())?;
        let id = NEXT_LEASE.fetch_add(1, Ordering::Relaxed);
        let lease = Arc::new(AndroidPresenterLease {
            id,
            vm,
            callbacks: global,
        });
        leases()
            .lock()
            .map_err(|_| "composer lease lock poisoned")?
            .insert(id, lease.clone());
        runtime().set_presenter(Some(lease));
        Ok(id)
    })();
    match res {
        Ok(id) => id as jlong,
        Err(err) => {
            let _ = env.throw_new("java/lang/IllegalStateException", err);
            0
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_close(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    segments_json: JString,
) {
    let removed = leases()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&(lease as u64)));
    if removed.is_none() {
        return;
    }
    let _ = removed;
    runtime().set_presenter(None);
    let ctx = read_jstring(&mut env, &context_id).unwrap_or_default();
    if !ctx.is_empty() {
        let segs = read_jstring(&mut env, &segments_json)
            .ok()
            .and_then(|raw| serde_json::from_str::<Vec<ComposerSegment>>(&raw).ok());
        let app = active_app().cloned();
        tauri::async_runtime::spawn(async move {
            let _ = runtime().detach(app, &ctx, segs).await;
        });
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_setDetectedLink(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    url: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    let Ok(ctx) = read_jstring(&mut env, &context_id) else {
        return;
    };
    let url_opt = read_jstring(&mut env, &url)
        .ok()
        .filter(|s| !s.trim().is_empty());
    runtime().set_detected_link(active_app(), &ctx, url_opt);
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_openLinkCard(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    segments_json: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    let Ok(ctx) = read_jstring(&mut env, &context_id) else {
        return;
    };
    let segments = read_jstring(&mut env, &segments_json)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<ComposerSegment>>(&s).ok())
        .unwrap_or_default();
    runtime().open_link_card(active_app(), &ctx, segments);
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_clearQuote(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    if let Ok(ctx) = read_jstring(&mut env, &context_id) {
        runtime().clear_quote(active_app(), &ctx);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_activateQuote(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    if let Ok(ctx) = read_jstring(&mut env, &context_id) {
        runtime().activate_quote(active_app(), &ctx);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_send(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    segments_json: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    let Ok(ctx) = read_jstring(&mut env, &context_id) else {
        return;
    };
    let segments = read_jstring(&mut env, &segments_json)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<ComposerSegment>>(&s).ok())
        .unwrap_or_default();
    let app = active_app().cloned();
    tauri::async_runtime::spawn(async move {
        let _ = runtime().send(app, &ctx, segments).await;
    });
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_reportGeometry(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    height_css_px: jint,
) {
    if !is_lease_active(lease) || height_css_px < 0 {
        return;
    }
    if let Ok(ctx) = read_jstring(&mut env, &context_id) {
        runtime().emit_host_event(
            active_app(),
            ComposerHostEvent::Geometry {
                context_id: ctx,
                composer_height_px: i64::from(height_css_px),
            },
        );
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_reportInteraction(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    if let Ok(ctx) = read_jstring(&mut env, &context_id) {
        runtime().emit_host_event(active_app(), ComposerHostEvent::Interaction { context_id: ctx });
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_pickAttachment(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    source: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    let Ok(ctx) = read_jstring(&mut env, &context_id) else {
        return;
    };
    let Ok(src) = read_jstring(&mut env, &source) else {
        return;
    };
    runtime().emit_host_event(
        active_app(),
        ComposerHostEvent::PickAttachment {
            context_id: ctx,
            source: src,
        },
    );
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_pickContact(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    if let Ok(ctx) = read_jstring(&mut env, &context_id) {
        runtime().emit_host_event(active_app(), ComposerHostEvent::PickContact { context_id: ctx });
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_confirmPaste(
    mut env: JNIEnv,
    _: JObject,
    lease: jlong,
    context_id: JString,
    files_json: JString,
) {
    if !is_lease_active(lease) {
        return;
    }
    let Ok(ctx) = read_jstring(&mut env, &context_id) else {
        return;
    };
    let files = read_jstring(&mut env, &files_json)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok())
        .unwrap_or_default();
    if !files.is_empty() {
        runtime().emit_host_event(
            active_app(),
            ComposerHostEvent::ConfirmPaste {
                context_id: ctx,
                files,
            },
        );
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_voiceHoldThresholdMs(
    _env: JNIEnv,
    _: JObject,
    has_draft: jboolean,
) -> jlong {
    voice_hold_threshold_ms(has_draft != 0) as jlong
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustComposerBridge_linkDebounceMs(
    _env: JNIEnv,
    _: JObject,
) -> jlong {
    COMPOSER_POLICY.link_debounce_ms as jlong
}
