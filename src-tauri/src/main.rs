mod audio;
mod library;
mod record;
mod render;

use anyhow::{ensure, Context, Result};
use audio::{Player, Status};
use library::Library;
use render::Config;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{mpsc, Arc},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, State};

type Reply<T> = std::result::Result<T, String>;
type Work = Box<dyn FnOnce(&mut Studio) + Send>;
struct Studio {
    library: Option<Arc<Library>>,
    player: Player,
    title: String,
}

struct App {
    work: mpsc::Sender<Work>,
    db: PathBuf,
    takes: PathBuf,
}

impl App {
    fn new(handle: &tauri::AppHandle) -> Result<Self> {
        let dir = handle.path().app_data_dir()?;
        fs::create_dir_all(&dir)?;
        let db = dir.join("studio.sqlite3");
        Connection::open(&db)?.execute_batch(
            "CREATE TABLE IF NOT EXISTS libraries (path TEXT PRIMARY KEY, settings TEXT, opened INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS takes (path TEXT PRIMARY KEY, library TEXT, title TEXT NOT NULL);"
        )?;
        let takes = handle.path().audio_dir()?.join("Soundcheck/Takes");
        let (work, rx) = mpsc::channel::<Work>();
        // CPAL streams stay on their owner thread. Only the output callback consumes the PCM queue.
        thread::Builder::new()
            .name("soundcheck".into())
            .spawn(move || {
                let mut studio = Studio {
                    library: None,
                    player: Player::default(),
                    title: String::new(),
                };
                loop {
                    studio.player.pump();
                    if studio.player.playing() {
                        match rx.recv_timeout(Duration::from_millis(3)) {
                            Ok(job) => job(&mut studio),
                            Err(mpsc::RecvTimeoutError::Timeout) => continue,
                            Err(_) => break,
                        }
                    } else if let Ok(job) = rx.recv() {
                        job(&mut studio);
                    } else {
                        break;
                    }
                }
            })?;
        Ok(Self { work, db, takes })
    }

    fn run<T: Send + 'static>(
        &self,
        task: impl FnOnce(&mut Studio) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (tx, rx) = mpsc::channel();
        self.work
            .send(Box::new(move |studio| {
                let _ = tx.send(task(studio));
            }))
            .map_err(|_| anyhow::anyhow!("Audio worker stopped"))?;
        rx.recv()?
    }

    fn check_take(&self, path: PathBuf) -> Result<PathBuf> {
        let db = Connection::open(&self.db)?;
        ensure!(
            path.parent() == Some(&self.takes)
                && db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM takes WHERE path=?1)",
                    [path.to_string_lossy().as_ref()],
                    |r| r.get::<_, bool>(0)
                )?,
            "Unknown recording"
        );
        Ok(path)
    }

    fn save_take(&self) -> Result<Option<Value>> {
        let take = self.run(|s| {
            if !s.player.recording() {
                return Ok(None);
            }
            Ok(Some((s.player.finish()?, std::mem::take(&mut s.title))))
        })?;
        let Some((path, title)) = take else {
            return Ok(None);
        };
        let db = Connection::open(&self.db)?;
        let title: String = db.query_row(
            "SELECT ?1 || ' · ' || strftime('%Y-%m-%d %H:%M:%S','now','localtime')",
            [title],
            |r| r.get(0),
        )?;
        db.execute(
            "INSERT INTO takes(path,library,title) VALUES (?1,?2,?3)",
            rusqlite::params![path.to_string_lossy(), last_path(&db)?, title],
        )?;
        Ok(Some(json!({"path":path,"title":title})))
    }
}

fn last_path(db: &Connection) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT path FROM libraries ORDER BY opened DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?)
}

fn message(e: impl std::fmt::Display) -> String {
    format!("{e:#}")
}

#[tauri::command]
async fn library(app: State<'_, App>, choose: bool) -> Reply<Option<Value>> {
    let path = if choose {
        rfd::AsyncFileDialog::new()
            .set_title("Open library, session or audio")
            .add_filter(
                "Soundcheck",
                &[
                    "json", "practice", "flac", "wav", "mp3", "m4a", "ogg", "aiff",
                ],
            )
            .pick_file()
            .await
            .map(|file| file.path().to_owned())
    } else {
        let db = Connection::open(&app.db).map_err(message)?;
        last_path(&db).map_err(message)?.map(PathBuf::from)
    };
    let Some(path) = path else { return Ok(None) };
    let db_path = app.db.clone();
    let (library, value) = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let library = Arc::new(Library::open(&path)?);
        let db = Connection::open(db_path)?;
        let key = path.to_string_lossy();
        db.execute("INSERT INTO libraries(path,opened) VALUES (?1,(SELECT COALESCE(MAX(opened),0)+1 FROM libraries)) ON CONFLICT(path) DO UPDATE SET opened=excluded.opened", [key.as_ref()])?;
        let prefs: Option<String> = db.query_row("SELECT settings FROM libraries WHERE path=?1", [key.as_ref()], |r| r.get(0))?;
        let settings = prefs.and_then(|s| serde_json::from_str::<Value>(&s).ok());
        let mut query = db.prepare("SELECT path,title FROM takes WHERE library=?1 ORDER BY rowid DESC")?;
        let takes = query.query_map([key.as_ref()], |r| Ok(json!({"path": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let data = json!({"path": path, "songs": library.songs, "settings": settings, "takes": takes});
        Ok((library, data))
    }).await.map_err(message)?.map_err(message)?;
    app.run(move |s| {
        ensure!(!s.player.recording(), "Stop recording first");
        s.player = Player::default();
        s.library = Some(library);
        Ok(())
    })
    .map_err(message)?;
    Ok(Some(value))
}

#[tauri::command]
async fn remember(app: State<'_, App>, settings: Value) -> Reply<()> {
    let db = Connection::open(&app.db).map_err(message)?;
    db.execute("UPDATE libraries SET settings=?1 WHERE path=(SELECT path FROM libraries ORDER BY opened DESC LIMIT 1)", [settings.to_string()]).map_err(message)?;
    Ok(())
}

#[tauri::command]
async fn load(app: State<'_, App>, song: String, part: String, set: String) -> Reply<()> {
    let library = app
        .run(|s| {
            ensure!(!s.player.recording(), "Stop recording first");
            s.player = Player::default();
            s.library.clone().context("Open a library first")
        })
        .map_err(message)?;
    let source = tauri::async_runtime::spawn_blocking(move || library.load(&song, &part, &set))
        .await
        .map_err(message)?
        .map_err(message)?;
    app.run(move |s| {
        s.player.source = Some(Arc::new(source));
        Ok(())
    })
    .map_err(message)
}

#[tauri::command]
async fn control(app: State<'_, App>, config: Config) -> Reply<()> {
    app.run(move |s| s.player.control(config)).map_err(message)
}

#[tauri::command]
async fn status(app: State<'_, App>) -> Reply<Status> {
    app.run(|s| Ok(s.player.status())).map_err(message)
}

async fn destination(name: &str, extension: &str) -> Option<PathBuf> {
    let name = Path::new(name).file_name()?.to_str()?;
    rfd::AsyncFileDialog::new()
        .set_file_name(name)
        .add_filter(extension, &[extension])
        .save_file()
        .await
        .map(|p| p.path().to_owned())
}

#[tauri::command]
async fn export_wav(app: State<'_, App>, name: String, start: f64, end: f64) -> Reply<bool> {
    let Some(path) = destination(&name, "wav").await else {
        return Ok(false);
    };
    let (source, config) = app
        .run(|s| {
            s.player
                .source
                .clone()
                .zip(s.player.config.clone())
                .context("Open audio first")
        })
        .map_err(message)?;
    tauri::async_runtime::spawn_blocking(move || {
        render::export(&source, config, start, end, &path)
    })
    .await
    .map_err(message)?
    .map_err(message)?;
    Ok(true)
}

#[tauri::command]
async fn save_score(name: String, xml: String) -> Reply<bool> {
    let Some(path) = destination(&name, "musicxml").await else {
        return Ok(false);
    };
    fs::write(path, xml).map_err(message)?;
    Ok(true)
}

#[tauri::command]
async fn inputs() -> Reply<Vec<String>> {
    record::inputs().map_err(message)
}

#[tauri::command]
async fn record(app: State<'_, App>, device: String, seconds: u32, title: String) -> Reply<()> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(message)?
        .as_millis();
    let folder = app.takes.join(format!("Take {stamp}"));
    app.run(move |s| {
        s.player.record(&device, seconds, folder)?;
        s.title = title;
        Ok(())
    })
    .map_err(message)
}

#[tauri::command]
async fn finish(app: State<'_, App>) -> Reply<Value> {
    app.save_take()
        .map_err(message)?
        .ok_or_else(|| "No active take".into())
}

#[tauri::command]
async fn preview(
    handle: tauri::AppHandle,
    app: State<'_, App>,
    path: PathBuf,
    track: String,
) -> Reply<PathBuf> {
    if !matches!(track.as_str(), "Mix" | "Backing" | "Guitar") {
        return Err("Unknown track".into());
    }
    let file = app
        .check_take(path)
        .map_err(message)?
        .join(format!("{track}.wav"));
    if !file.is_file() || file.is_symlink() || file.parent().unwrap().is_symlink() {
        return Err("Recording missing or moved".into());
    }
    handle
        .asset_protocol_scope()
        .allow_file(&file)
        .map_err(message)?;
    Ok(file)
}

#[tauri::command]
async fn reveal(app: State<'_, App>, path: PathBuf) -> Reply<()> {
    Command::new("/usr/bin/open")
        .arg(app.check_take(path).map_err(message)?)
        .spawn()
        .map_err(message)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(App::new(app.handle())?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            library, remember, load, control, status, export_wav, save_score, inputs, record,
            finish, preview, reveal
        ])
        .build(tauri::generate_context!())
        .expect("Could not start Soundcheck")
        .run(|handle, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                if let Err(e) = handle.state::<App>().save_take() {
                    eprintln!("Saving recording: {e:#}");
                }
            }
        });
}
