use crate::download_history::{delete_recorded_file, DownloadHistoryStorage, StoredDownloadRecord};

async fn with_store<T: Send + 'static>(
    operation: impl FnOnce(DownloadHistoryStorage<'_>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let work = crate::native_db::capture_database_work()?;
    tauri::async_runtime::spawn_blocking(move || {
        work.with_database(|connection| operation(DownloadHistoryStorage::new(connection)))
            .map_err(|error| error.to_string())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn native_download_put(record: StoredDownloadRecord) -> Result<(), String> {
    with_store(move |store| store.put(&record)).await
}

#[tauri::command]
pub(crate) async fn native_download_list() -> Result<Vec<StoredDownloadRecord>, String> {
    with_store(|store| store.list()).await
}

async fn delete_destination(destination: &str) -> Result<(), String> {
    if destination.starts_with("content://") {
        #[cfg(target_os = "android")]
        {
            let uri = destination.to_string();
            return tauri::async_runtime::spawn_blocking(move || {
                crate::android_upload_source::delete_saved_uri(&uri)
            })
            .await
            .map_err(|error| error.to_string())?;
        }
        #[cfg(not(target_os = "android"))]
        {
            return Ok(());
        }
    }
    delete_recorded_file(destination)
}

#[tauri::command]
pub(crate) async fn native_download_remove(
    id: String,
    delete_file: Option<bool>,
) -> Result<(), String> {
    let destination = with_store(move |store| store.remove(&id)).await?;
    if !delete_file.unwrap_or(false) {
        return Ok(());
    }
    if let Some(destination) = destination {
        delete_destination(&destination).await?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn native_download_open(id: String, app: tauri::AppHandle) -> Result<(), String> {
    let record = with_store(move |store| store.get(&id))
        .await?
        .ok_or_else(|| "download record not found".to_string())?;
    if record.phase != "completed" {
        return Err("download is not completed".into());
    }
    let destination = record
        .destination
        .filter(|path| !path.is_empty())
        .ok_or_else(|| "download destination unavailable".to_string())?;
    if destination.starts_with("content://") {
        #[cfg(target_os = "android")]
        {
            let _ = app;
            let mime_type = record.mime_type;
            return tauri::async_runtime::spawn_blocking(move || {
                crate::android_upload_source::open_saved_uri(&destination, &mime_type)
            })
            .await
            .map_err(|error| error.to_string())?;
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = app;
            return Err("saved file not found".into());
        }
    }
    let metadata = std::fs::symlink_metadata(&destination).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "saved file not found".to_string()
        } else {
            format!("stat download destination: {error}")
        }
    })?;
    if !metadata.file_type().is_file() {
        return Err("saved file not found".into());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(&destination, None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn native_download_clear(delete_files: bool) -> Result<(), String> {
    let destinations = with_store(|store| store.clear()).await?;
    if !delete_files {
        return Ok(());
    }
    for destination in destinations {
        delete_destination(&destination).await?;
    }
    Ok(())
}
