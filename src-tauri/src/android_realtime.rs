//! JNI is an OS callback adapter only; transport and projection live in the shared Rust core.
use crate::realtime::{Run, Supervisor};
use jni::{
    objects::{GlobalRef, JObject, JValue},
    sys::{jboolean, jlong, jstring},
    JNIEnv, JavaVM,
};
use serde_json::Value;
use std::sync::Arc;

fn runtime() -> &'static Supervisor {
    crate::realtime::runtime()
}

pub(crate) struct Host {
    vm: JavaVM,
    object: GlobalRef,
}

impl Host {
    pub(crate) fn call_frame(&self, run: &Run, frame: &Value) {
        self.invoke_json(run, "onCallFrame", frame);
    }

    pub(crate) fn force_logout(&self, run: &Run, reason: Option<&str>) {
        if let Some(envelope) =
            run.event_payload("FORCE_LOGOUT", reason.unwrap_or_default(), Value::Null)
        {
            self.invoke_json(run, "onForceLogout", &envelope);
        }
    }

    pub(crate) fn incoming_call(&self, run: &Run, mut data: Value) {
        if let Some(envelope) = run.event_payload("CALL_RECOVERY", "", Value::Null) {
            data["loginSessionId"] = envelope["loginSessionId"].clone();
            self.invoke_json(run, "onIncomingCall", &data);
        }
    }

    pub(crate) fn origin(&self, run: &Run, origin: &str, mode: &str) {
        self.invoke(run, |env, callback, lease| {
            let origin = JObject::from(env.new_string(origin)?);
            let mode = JObject::from(env.new_string(mode)?);
            env.call_method(
                callback,
                "onOriginActive",
                "(JLjava/lang/String;Ljava/lang/String;)V",
                &[
                    JValue::Long(lease),
                    JValue::Object(&origin),
                    JValue::Object(&mode),
                ],
            )?;
            Ok(())
        });
    }

    pub(crate) fn identity(&self, run: &Run, user: i32, session: i64) {
        self.invoke(run, |env, callback, lease| {
            env.call_method(
                callback,
                "onIdentity",
                "(JIJ)V",
                &[
                    JValue::Long(lease),
                    JValue::Int(user),
                    JValue::Long(session),
                ],
            )?;
            Ok(())
        });
    }

    fn invoke_json(&self, run: &Run, method: &str, value: &Value) {
        self.invoke(run, |env, callback, lease| {
            let data = JObject::from(env.new_string(value.to_string())?);
            env.call_method(
                callback,
                method,
                "(JLjava/lang/String;)V",
                &[JValue::Long(lease), JValue::Object(&data)],
            )?;
            Ok(())
        });
    }

    fn invoke(
        &self,
        run: &Run,
        call: impl FnOnce(&mut JNIEnv, &JObject, jlong) -> jni::errors::Result<()>,
    ) {
        if !run.authenticated() {
            return;
        }
        let Ok(mut env) = self.vm.attach_current_thread() else {
            return;
        };
        // The service object survives worker retries. Always use the originating worker's lease.
        let _ = env.with_local_frame(32, |env| -> jni::errors::Result<()> {
            if !run.authenticated() {
                return Ok(());
            }
            call(env, self.object.as_obj(), run.lease as jlong)
        });
        // A Java callback must never poison an attached Rust worker thread. No exception text
        // is logged: event payloads and credentials can appear in platform exception messages.
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_realtimeStart(
    mut env: JNIEnv,
    _: JObject,
    callbacks: JObject,
) -> jlong {
    let result = (|| -> Result<i64, String> {
        let proxy = crate::android_runtime::proxy_state()?.clone();
        // Each service instance owns its own callback object and nonzero lease.
        let host = Arc::new(Host {
            vm: env.get_java_vm().map_err(|e| e.to_string())?,
            object: env.new_global_ref(callbacks).map_err(|e| e.to_string())?,
        });
        let lease = runtime().replace(proxy, host);
        Ok(lease as i64)
    })();
    match result {
        Ok(lease) => lease,
        Err(error) => {
            let _ = env.throw_new("java/lang/IllegalStateException", error);
            0
        }
    }
}
#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_realtimeIsCurrent(
    _: JNIEnv,
    _: JObject,
    generation: jlong,
) -> jboolean {
    runtime().is_current_generation(generation as u64) as jboolean
}
#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_realtimeStop(
    _: JNIEnv,
    _: JObject,
    lease: jlong,
) {
    runtime().stop(lease as u64);
}
#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_realtimeNet(
    _: JNIEnv,
    _: JObject,
    lease: jlong,
    online: jboolean,
) {
    runtime().net(lease as u64, online != 0, false);
}
#[no_mangle]
pub extern "system" fn Java_com_soms_client_RustRuntimeBridge_realtimePickOrigin(
    env: JNIEnv,
    _: JObject,
) -> jstring {
    let value = crate::android_runtime::proxy_state()
        .ok()
        .and_then(|proxy| tauri::async_runtime::block_on(crate::pick_origin_race(proxy)));
    value
        .and_then(|v| env.new_string(v).ok())
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}
