use jni::objects::{JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;
use std::sync::OnceLock;

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_notificationPresentationChanged(
    _env: JNIEnv,
    _receiver: JObject,
    visible: jni::sys::jboolean,
    focused: jni::sys::jboolean,
) {
    if let Some(app) = crate::notification_platform::APP.get() {
        crate::window_lifecycle::report_focus(app, visible != 0 && focused != 0);
    }
    crate::android_notifications::presentation_changed();
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_offerNotificationClick(
    mut env: JNIEnv, _receiver: JObject, value: JString,
) -> jni::sys::jboolean {
    let admitted = env.get_string(&value).ok().and_then(|raw| {
        let raw: String = raw.into();
        crate::native_db::notifications::opening::NotificationClickIntent::parse(&raw)
    });
    if let Some(intent) = admitted {
        crate::notification_click::offer(intent);
        1
    } else {
        0
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_queryNotifications(
    mut env: JNIEnv,
    _receiver: JObject,
    _user_id: jni::sys::jint,
    request: JString,
    allow_alert: jni::sys::jboolean,
) {
    let result = (|| -> Result<(), String> {
        let proxy = proxy_state()?;
        let raw: String = env.get_string(&request).map_err(|e| e.to_string())?.into();
        let request = serde_json::from_str::<crate::native_db::notifications::FeedSyncRequest>(&raw)
            .map_err(|e| e.to_string())?;
        let batch = tauri::async_runtime::block_on(crate::native_db::notifications::synchronize_request(
            proxy, request,
        ))?;
        if let Some(batch) = batch {
            tauri::async_runtime::block_on(crate::android_notifications::deliver_batch(batch, allow_alert != 0))?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _ = env.throw_new("java/lang/IllegalStateException", error);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_syncStateFeed(
    mut env: JNIEnv,
    _receiver: JObject,
    user_id: jni::sys::jint,
    target: jni::sys::jlong,
) -> jstring {
    let result = (|| -> Result<String, String> {
        let proxy = proxy_state()?;
        let cursor = tauri::async_runtime::block_on(
            crate::native_db::state_feed_sync::synchronize(proxy, crate::native_db::attention::FeedBoundary::Through(target)),
        )?;
        Ok(serde_json::json!({ "userId": user_id, "cursor": cursor }).to_string())
    })();
    match result {
        Ok(value) => env
            .new_string(value)
            .map(|value| value.into_raw())
            .unwrap_or_else(|_| std::ptr::null_mut()),
        Err(error) => {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_getNotificationPreference(
    mut env: JNIEnv,
    _receiver: JObject,
    key: JString,
) -> jstring {
    let result = (|| -> Result<Option<String>, String> {
        let key: String = env.get_string(&key).map_err(|e| e.to_string())?.into();
        crate::native_db::preferences::read_notification_preference(&key)
    })();
    match result {
        Ok(Some(value)) => env
            .new_string(value)
            .map(|value| value.into_raw())
            .unwrap_or_else(|_| std::ptr::null_mut()),
        Ok(None) => std::ptr::null_mut(),
        Err(error) => {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_setNotificationPreference(
    mut env: JNIEnv,
    _receiver: JObject,
    key: JString,
    value: JString,
) {
    let result = (|| -> Result<(), String> {
        let key: String = env.get_string(&key).map_err(|e| e.to_string())?.into();
        let value: String = env.get_string(&value).map_err(|e| e.to_string())?.into();
        crate::native_db::preferences::write_notification_preference(&key, &value)
    })();
    if let Err(error) = result {
        let _ = env.throw_new("java/lang/IllegalStateException", error);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_queryCallPeer(
    mut env: JNIEnv,
    _receiver: JObject,
    _user_id: jni::sys::jint,
    thread_id: jni::sys::jint,
    account: JString,
    namespace_id: jni::sys::jint,
) -> jstring {
    let result = (|| -> Result<Option<String>, String> {
        let account: String = env.get_string(&account).map_err(|e| e.to_string())?.into();
        crate::native_db::call_peer::read_call_peer(
            i64::from(thread_id),
            &account,
            i64::from(namespace_id),
        )?
        .map(|value| serde_json::to_string(&value).map_err(|e| e.to_string()))
        .transpose()
    })();
    match result {
        Ok(Some(value)) => env
            .new_string(value)
            .map(|value| value.into_raw())
            .unwrap_or_else(|_| std::ptr::null_mut()),
        Ok(None) => std::ptr::null_mut(),
        Err(error) => {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
            std::ptr::null_mut()
        }
    }
}

static PROXY: OnceLock<crate::ServerSessionState> = OnceLock::new();

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_isLoginSessionCurrent(
    mut env: JNIEnv,
    _receiver: JObject,
    session: JString,
) -> jni::sys::jboolean {
    let current = (|| -> Result<bool, String> {
        let session: String = env.get_string(&session).map_err(|e| e.to_string())?.into();
        let id = crate::login_session_store::LoginSessionId::try_from(session)
            .map_err(|e| e.to_string())?;
        Ok(crate::native_db::is_login_session_current(&id))
    })();
    u8::from(current.unwrap_or(false))
}

pub(crate) fn proxy_state() -> Result<&'static crate::ServerSessionState, String> {
    PROXY
        .get()
        .ok_or_else(|| "Android Rust runtime is not initialized".into())
}

/// Loading the library and admitting database access do not create a Tauri app or WebView.
#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_initializeRuntime(
    mut env: JNIEnv,
    _receiver: JObject,
    data_directory: JString,
    token: JString,
    login_session_id: JString,
) -> jstring {
    let result = (|| -> Result<jstring, String> {
        let directory: String = env
            .get_string(&data_directory)
            .map_err(|e| format!("read database directory: {e}"))?
            .into();
        crate::android_notifications::initialize(&mut env)?;
        crate::logout_platform::initialize(&mut env)?;
        crate::launch::android::initialize(&mut env)?;
        let path = crate::native_db::location::initialize(std::path::Path::new(&directory))?;
        crate::native_db::initialize_preferences()?;
        if let Err(error) = crate::native_db::initialize_login_cache() {
            log::warn!("login cache initialization requires repair: {error}");
        }
        if let Err(error) = crate::native_db::resume_local_cleanup() {
            log::warn!("login cleanup will be retried: {error}");
        }
        let mut stored = |value: &JString| -> Result<Option<String>, String> {
            if value.is_null() {
                return Ok(None);
            }
            let text: String = env.get_string(value).map_err(|e| e.to_string())?.into();
            Ok(Some(text).filter(|text| !text.is_empty()))
        };
        let token = stored(&token)?;
        let session_uuid = stored(&login_session_id)?;
        let state = crate::ServerSessionState::new();
        // Eagerly start the same async runtime Tauri uses later; this performs no network I/O.
        let _ = tauri::async_runtime::handle();
        crate::native_db::reconcile_cold_start_credential(
            token.as_deref().zip(session_uuid.as_deref()),
        )?;
        crate::server_setup::restore(&state)?;
        PROXY
            .set(state)
            .map_err(|_| "Android Rust runtime already initialized")?;
        env.new_string(path.to_str().ok_or("invalid database path encoding")?)
            .map(|value| value.into_raw())
            .map_err(|e| format!("return database path: {e}"))
    })();
    match result {
        Ok(path) => path,
        Err(error) => {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_persistSessionToken(
    mut env: JNIEnv,
    _receiver: JObject,
    token: JString,
    session_uuid: JString,
    storage: JObject,
) {
    let result = (|| -> Result<(), String> {
        let token = if token.is_null() {
            None
        } else {
            let value: String = env.get_string(&token).map_err(|e| e.to_string())?.into();
            Some(value).filter(|value| !value.is_empty())
        };
        if session_uuid.is_null() {
            return Err("session UUID is required".into());
        }
        let session_uuid: String = env
            .get_string(&session_uuid)
            .map_err(|e| e.to_string())?
            .into();
        if session_uuid.is_empty() {
            return Err("session UUID must not be empty".into());
        }
        let store = || {
            env.call_method(&storage, "run", "()V", &[])
                .map(|_| ())
                .map_err(|e| e.to_string())
        };
        match token {
            Some(token) => crate::credential_storage::persist(&session_uuid, &token, store),
            None => {
                // Server-forced teardown (FORCE_LOGOUT) arrives while the login may still be
                // admitted. The platform adapter cannot drive the renderer logout flow, so end
                // the matching epoch with the same semantics as the clear_session_token command
                // before entering the storage lane. Credential deletion only executes the
                // coordinator's command; it does not arbitrate session ownership.
                let id =
                    crate::login_session_store::LoginSessionId::try_from(session_uuid.clone())?;
                crate::native_db::end_current_login_if_matching(&id)?;
                crate::credential_storage::clear(store)
            }
        }
    })();
    if let Err(error) = result {
        if !env.exception_check().unwrap_or(true) {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_pushTokenRotated(
    mut env: JNIEnv,
    _receiver: JObject,
    token: JString,
) {
    let result = (|| -> Result<(), String> {
        if token.is_null() {
            return Err("push token is required".into());
        }
        let token: String = env.get_string(&token).map_err(|e| e.to_string())?.into();
        if token.is_empty() {
            return Err("push token must not be empty".into());
        }
        crate::push_registration::on_fcm_token(token);
        // The token may arrive before any login or HELLO; reconcile returns
        // early until both facts exist, and the next HELLO retries.
        tauri::async_runtime::spawn(async move {
            let proxy = match proxy_state() {
                Ok(proxy) => proxy,
                Err(error) => {
                    log::warn!("push registration skipped: {error}");
                    return;
                }
            };
            let Ok(work) = crate::native_db::capture_database_work() else {
                return; // no admitted login; HELLO reconciliation retries later.
            };
            let Ok(mut request) = crate::login_request::LoginRequest::capture(
                proxy,
                work.owner().clone(),
            ) else {
                return;
            };
            if let Err(error) = crate::push_registration::reconcile(work, request).await {
                log::warn!("push registration failed; next HELLO retries: {error}");
            }
        });
        Ok(())
    })();
    if let Err(error) = result {
        if !env.exception_check().unwrap_or(true) {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_readFirebaseConfig(
    mut env: JNIEnv,
    _receiver: JObject,
) -> jstring {
    match crate::server_setup::read_firebase_config_json() {
        Ok(Some(json)) => match env.new_string(json) {
            Ok(value) => value.into_raw(),
            Err(error) => {
                if !env.exception_check().unwrap_or(true) {
                    let _ = env.throw_new("java/lang/IllegalStateException", error.to_string());
                }
                std::ptr::null_mut()
            }
        },
        Ok(None) => std::ptr::null_mut(),
        Err(error) => {
            if !env.exception_check().unwrap_or(true) {
                let _ = env.throw_new("java/lang/IllegalStateException", error);
            }
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_publishViewportObservation(
    mut env: JNIEnv,
    _receiver: JObject,
    observation_json: JString,
) {
    use tauri::Emitter;
    if observation_json.is_null() {
        return;
    }
    let Ok(raw) = env.get_string(&observation_json) else {
        return;
    };
    let text: String = raw.into();
    let Ok(payload) = serde_json::from_str::<serde_json::Value>(&text) else {
        return;
    };
    if let Some(app) = crate::ANDROID_APP.get() {
        let _ = app.emit("native-viewport-observation", payload);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_getServerOrigins(
    mut env: JNIEnv,
    _receiver: JObject,
) -> jstring {
    let result = (|| -> Result<String, String> {
        let state = proxy_state()?;
        let routes = state.routes.snapshot();
        let primary = &routes.primary;
        let secondary = &routes.secondary;
        let mode = match routes.mode {
            crate::OriginMode::Primary => "primary",
            crate::OriginMode::Secondary => "secondary",
        };
        Ok(
            serde_json::json!({ "primary": primary, "secondary": secondary, "mode": mode,
            "configured": primary != crate::DEFAULT_API_ORIGIN })
            .to_string(),
        )
    })();
    match result {
        Ok(value) => env
            .new_string(value)
            .map(|value| value.into_raw())
            .unwrap_or(std::ptr::null_mut()),
        Err(error) => {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
            std::ptr::null_mut()
        }
    }
}
