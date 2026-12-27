//! Android launch-overlay adapter invoked from Rust's shared `launch_update` command.
use jni::{
    objects::{GlobalRef, JObject},
    JNIEnv, JavaVM,
};
use std::sync::OnceLock;

struct Adapter {
    vm: JavaVM,
    class: GlobalRef,
}

static ADAPTER: OnceLock<Adapter> = OnceLock::new();

pub(crate) fn initialize(env: &mut JNIEnv) -> Result<(), String> {
    let class = env
        .find_class("com/soms/client/MainActivity")
        .map_err(|e| e.to_string())?;
    ADAPTER
        .set(Adapter {
            vm: env.get_java_vm().map_err(|e| e.to_string())?,
            class: env.new_global_ref(class).map_err(|e| e.to_string())?,
        })
        .map_err(|_| "launch adapter already initialized".into())
}

pub(crate) fn finish() -> Result<(), String> {
    let adapter = ADAPTER.get().ok_or("launch adapter not initialized")?;
    let mut env = adapter
        .vm
        .attach_current_thread()
        .map_err(|e| e.to_string())?;
    env.push_local_frame(8).map_err(|e| e.to_string())?;
    let result = (|| {
        let class: &jni::objects::JClass = adapter.class.as_obj().into();
        env.call_static_method(class, "finishLaunchFromRust", "()V", &[])
            .map_err(|_| "Android finishLaunchFromRust failed".to_owned())?;
        Ok(())
    })();
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    unsafe {
        let _ = env.pop_local_frame(&JObject::null());
    }
    result
}
