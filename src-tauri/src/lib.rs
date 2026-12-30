#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "linux", target_arch = "x86_64")
)))]
compile_error!("Meridian desktop supports only macOS ARM64 and Linux x64");

use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use log::{error, info, warn};
use tauri::Manager;
use tauri_plugin_window_state::StateFlags;

const DEFAULT_BACKEND_PORT: u16 = 18321;
const BACKEND_HOST: &str = "127.0.0.1";

#[derive(Clone, Copy)]
struct BackendPort(u16);

fn bind_available_port(port: u16) -> io::Result<u16> {
    let listener = TcpListener::bind((BACKEND_HOST, port))?;
    let selected = listener.local_addr()?.port();
    drop(listener);
    Ok(selected)
}

fn choose_backend_port<F>(requested: Option<&str>, mut bind: F) -> Result<u16, String>
where
    F: FnMut(u16) -> io::Result<u16>,
{
    if let Some(raw) = requested {
        let port = raw
            .parse::<u16>()
            .ok()
            .filter(|port| *port != 0)
            .ok_or_else(|| {
                "MERIDIAN_BACKEND_PORT must be an integer from 1 to 65535".to_string()
            })?;
        return bind(port).map_err(|error| {
            format!("MERIDIAN_BACKEND_PORT {port} is unavailable on {BACKEND_HOST}: {error}")
        });
    }

    match bind(DEFAULT_BACKEND_PORT) {
        Ok(port) => Ok(port),
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => bind(0).map_err(|fallback| {
            format!(
                "backend port {DEFAULT_BACKEND_PORT} is occupied and no fallback loopback port is available: {fallback}"
            )
        }),
        Err(error) => Err(format!(
            "backend port {DEFAULT_BACKEND_PORT} is unavailable on {BACKEND_HOST}: {error}"
        )),
    }
}

fn select_backend_port() -> Result<u16, String> {
    let requested = std::env::var("MERIDIAN_BACKEND_PORT").ok();
    choose_backend_port(requested.as_deref(), bind_available_port)
}
#[cfg(target_os = "macos")]
const HEALTH_CHECK_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(target_os = "linux")]
const HEALTH_CHECK_TIMEOUT: Duration = Duration::from_secs(120);
const HEALTH_CHECK_INTERVAL: Duration = Duration::from_millis(250);

struct BackendState {
    child: Mutex<Option<tauri_plugin_shell::process::CommandChild>>,
}

fn stop_backend(state: &BackendState, reason: &str) {
    let child = match state.child.lock() {
        Ok(mut guard) => guard.take(),
        Err(_) => {
            warn!("BackendState mutex poisoned — cannot stop sidecar on {reason}");
            return;
        }
    };
    if let Some(child) = child {
        info!("{reason} — killing backend sidecar");
        if let Err(error) = child.kill() {
            warn!("Failed to kill backend sidecar: {error}");
        }
    }
}

#[tauri::command]
fn get_backend_port(port: tauri::State<'_, BackendPort>) -> u16 {
    port.0
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle, state: tauri::State<'_, BackendState>) {
    stop_backend(state.inner(), "Data directory change");
    app.restart();
}

fn backend_is_healthy(port: u16) -> bool {
    let Ok(mut stream) = TcpStream::connect((BACKEND_HOST, port)) else {
        return false;
    };
    let timeout = Some(Duration::from_secs(1));
    if stream.set_read_timeout(timeout).is_err() || stream.set_write_timeout(timeout).is_err() {
        return false;
    }
    let request =
        format!("GET /health HTTP/1.1\r\nHost: {BACKEND_HOST}:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut status = String::new();
    let Ok(read) = BufReader::new(stream).read_line(&mut status) else {
        return false;
    };
    if read == 0 {
        return false;
    }
    status.starts_with("HTTP/1.1 200") || status.starts_with("HTTP/1.0 200")
}

fn wait_for_backend(port: u16) -> bool {
    let addr = format!("{}:{}", BACKEND_HOST, port);
    let start = Instant::now();
    while start.elapsed() < HEALTH_CHECK_TIMEOUT {
        if backend_is_healthy(port) {
            info!("Backend ready on {}", addr);
            return true;
        }
        std::thread::sleep(HEALTH_CHECK_INTERVAL);
    }
    error!(
        "Backend did not respond on {} within {:?}",
        addr, HEALTH_CHECK_TIMEOUT
    );
    false
}

fn write_private_new_file(path: &Path, content: &[u8]) -> io::Result<bool> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "config path has no parent"))?;

    for attempt in 0..100_u32 {
        let tmp = parent.join(format!(
            ".meridian.json.tmp.{}.{}",
            std::process::id(),
            attempt
        ));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }

        let mut file = match options.open(&tmp) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        };
        let result = (|| {
            file.write_all(content)?;
            file.sync_all()?;
            match fs::hard_link(&tmp, path) {
                Ok(()) => Ok(true),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
                Err(error) => Err(error),
            }
        })();
        drop(file);
        let cleanup_result = fs::remove_file(&tmp);
        if let Err(error) = cleanup_result {
            if result.is_ok() {
                return Err(error);
            }
        }
        #[cfg(unix)]
        if matches!(result, Ok(true)) {
            fs::File::open(parent)?.sync_all()?;
        }
        return result;
    }

    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not allocate a private temporary config file",
    ))
}

fn seed_default_data_dir_at(home_dir: &Path, app_data_dir: &Path) -> io::Result<bool> {
    let rc_path = home_dir.join(".meridian.json");
    if rc_path.exists() {
        return Ok(false);
    }

    let data_dir = app_data_dir.join("data");
    fs::create_dir_all(&data_dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&data_dir, fs::Permissions::from_mode(0o700))?;
    }

    let content = serde_json::to_vec_pretty(&serde_json::json!({"data_dir": data_dir}))
        .map_err(io::Error::other)?;
    write_private_new_file(&rc_path, &content)
}

fn seed_default_data_dir(app_data_dir: &Path) {
    let home_dir = dirs::home_dir().unwrap_or_default();

    if home_dir.as_os_str().is_empty() {
        warn!("Could not resolve home directory — skipping rc file seed");
        return;
    }

    match seed_default_data_dir_at(&home_dir, app_data_dir) {
        Ok(true) => info!("Seeded private default data directory configuration"),
        Ok(false) => info!("Found existing data directory configuration"),
        Err(error) => warn!(
            "Failed to seed default data directory configuration: {}",
            error
        ),
    }
}

pub fn run() {
    env_logger::init();
    let selected_backend_port = select_backend_port().unwrap_or_else(|error| {
        panic!("failed to select backend port: {error}");
    });

    let mut context = tauri::generate_context!();
    let mut builder = tauri::Builder::default();
    if std::env::var("MERIDIAN_LAUNCH_SMOKE").as_deref() == Ok("1") {
        info!("Launch smoke: no single-instance lock, in-memory webview storage");
        for window in &mut context.config_mut().app.windows {
            window.incognito = true;
        }
    } else {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    let app = builder
        .plugin(tauri_plugin_shell::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .manage(BackendPort(selected_backend_port))
        .manage(BackendState {
            child: Mutex::new(None),
        })
        .setup(|app| {
            #[cfg(not(debug_assertions))]
            {
                use tauri_plugin_shell::ShellExt;

                let app_data = app.path().app_data_dir().map_err(|e| {
                    error!("Failed to resolve app data dir: {}", e);
                    e.to_string()
                })?;
                seed_default_data_dir(&app_data);

                let backend_port = app.state::<BackendPort>().0;

                let cors_origins = format!(
                    "tauri://localhost,http://tauri.localhost,https://tauri.localhost,http://127.0.0.1:{}",
                    backend_port
                );

                info!("Starting backend sidecar on port {}", backend_port);

                let sidecar = app
                    .shell()
                    .sidecar("meridian-backend")
                    .map_err(|e| {
                        error!("Failed to locate sidecar binary: {}", e);
                        e.to_string()
                    })?
                    .args([
                        "--port",
                        &backend_port.to_string(),
                        "--host",
                        BACKEND_HOST,
                    ])
                    .envs([("CORS_ORIGINS", cors_origins)]);

                let (mut rx, child) = sidecar.spawn().map_err(|e| {
                    error!("Failed to spawn backend sidecar: {}", e);
                    e.to_string()
                })?;

                if let Ok(mut guard) = app.state::<BackendState>().child.lock() {
                    *guard = Some(child);
                } else {
                    warn!("BackendState mutex poisoned — sidecar cleanup may fail");
                }

                tauri::async_runtime::spawn(async move {
                    use tauri_plugin_shell::process::CommandEvent;
                    while let Some(event) = rx.recv().await {
                        match event {
                            CommandEvent::Stdout(line) => {
                                info!("[backend] {}", String::from_utf8_lossy(&line));
                            }
                            CommandEvent::Stderr(line) => {
                                warn!("[backend] {}", String::from_utf8_lossy(&line));
                            }
                            CommandEvent::Terminated(status) => {
                                error!("[backend] process terminated: {:?}", status);
                                break;
                            }
                            CommandEvent::Error(err) => {
                                error!("[backend] error: {}", err);
                            }
                            _ => {}
                        }
                    }
                });

                if let Some(window) = app.get_webview_window("main") {
                    if !wait_for_backend(backend_port) {
                        stop_backend(
                            app.state::<BackendState>().inner(),
                            "Backend readiness failed",
                        );
                        return Err(format!(
                            "backend did not become healthy on {BACKEND_HOST}:{backend_port}"
                        )
                        .into());
                    }
                    let _ = window.show();
                }
            }

            #[cfg(debug_assertions)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let state: tauri::State<'_, BackendState> = window.state();
                stop_backend(state.inner(), "Window close requested");
            }
        })
        .invoke_handler(tauri::generate_handler![get_backend_port, restart_app])
        .build(context)
        .expect("error while running Meridian");

    app.run(|app_handle, event| {
        if matches!(
            event,
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
        ) {
            stop_backend(
                app_handle.state::<BackendState>().inner(),
                "Application exit requested",
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{ErrorKind, Read as _};

    fn test_root(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "meridian-rust-test-{}-{}",
            std::process::id(),
            name
        ))
    }

    #[test]
    fn occupied_default_port_uses_ephemeral_fallback() {
        let mut requested_ports = Vec::new();
        let selected = choose_backend_port(None, |port| {
            requested_ports.push(port);
            if port == DEFAULT_BACKEND_PORT {
                Err(io::Error::new(ErrorKind::AddrInUse, "occupied"))
            } else {
                assert_eq!(port, 0);
                Ok(43123)
            }
        })
        .unwrap();

        assert_eq!(selected, 43123);
        assert_eq!(requested_ports, vec![DEFAULT_BACKEND_PORT, 0]);
    }

    #[test]
    fn unavailable_explicit_port_fails_closed() {
        let error = choose_backend_port(Some("43123"), |port| {
            assert_eq!(port, 43123);
            Err(io::Error::new(ErrorKind::AddrInUse, "occupied"))
        })
        .unwrap_err();

        assert!(error.contains("43123"));
        assert!(error.contains("unavailable"));
    }

    #[test]
    fn invalid_explicit_port_is_rejected() {
        let error = choose_backend_port(Some("0"), |_| Ok(0)).unwrap_err();
        assert!(error.contains("1 to 65535"));
    }

    #[test]
    fn health_probe_requires_http_200() {
        fn probe(status: &'static str) -> bool {
            let listener = TcpListener::bind((BACKEND_HOST, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0_u8; 256];
                let _ = stream.read(&mut request).unwrap();
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
            });
            let healthy = backend_is_healthy(port);
            server.join().unwrap();
            healthy
        }

        assert!(probe("200 OK"));
        assert!(!probe("503 Service Unavailable"));
    }

    #[test]
    fn first_launch_config_is_private_and_not_overwritten() {
        let root = test_root("private-config");
        let home = root.join("home");
        let app_data = root.join("app-data");
        fs::create_dir_all(&home).unwrap();

        assert!(seed_default_data_dir_at(&home, &app_data).unwrap());
        let rc = home.join(".meridian.json");
        let initial = fs::read(&rc).unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&initial).unwrap();
        assert_eq!(parsed["data_dir"], serde_json::json!(app_data.join("data")));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&rc).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(app_data.join("data"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }

        assert!(!seed_default_data_dir_at(&home, &root.join("other-app-data")).unwrap());
        assert_eq!(fs::read(&rc).unwrap(), initial);
        assert!(!home.read_dir().unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains(".tmp.")));

        fs::remove_dir_all(root).unwrap();
    }
}
