//! Shared watcher. Native notifications are hints, never paths to read blindly.
//! Diffing the public note tree also handles directory renames, and keeps noisy
//! atomic saves (including their temporary files) out of the event contract.
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{self, RecvTimeoutError, SyncSender, TrySendError},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime};

use notify::event::{MetadataKind, ModifyKind};
use notify::{Config, Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;

use super::attachments::attachment_mime;
use super::indexes::VaultIndexes;
use super::note::{read_public_note, MAX_NOTE_BYTES};
use super::types::NoteMeta;
#[cfg(test)]
use super::vault::list_notes;
use super::vault::{
    display_path, is_native_diagram_name, is_public_component, is_public_note_name,
    list_linkable_files,
};

const BATCH_CAPACITY: usize = 256;
const COALESCE: Duration = Duration::from_millis(80);
const RETRY: Duration = Duration::from_secs(2);
const SANITY_POLL: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum VaultEventKind {
    Create,
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEvent {
    pub kind: VaultEventKind,
    pub path: String,
    pub root_path: String,
}

pub struct VaultChanges {
    pub events: Vec<VaultEvent>,
    /// The native backend or bounded input queue reported a discontinuity.
    pub resync: bool,
}

#[derive(Default)]
struct Batch {
    hints: HashSet<String>,
    resync: bool,
}

impl Batch {
    fn add(&mut self, root: &Path, event: notify::Result<Event>) {
        let Ok(event) = event else {
            self.resync = true;
            return;
        };
        if event.need_rescan() {
            self.resync = true;
        }
        if matches!(
            event.kind,
            EventKind::Access(_)
                | EventKind::Modify(ModifyKind::Metadata(MetadataKind::AccessTime))
        ) {
            return;
        }
        if event.paths.is_empty() {
            self.resync = true;
        }
        for path in event.paths {
            let Ok(relative) = path
                .strip_prefix(root)
                .or_else(|_| dunce::simplified(&path).strip_prefix(dunce::simplified(root)))
            else {
                self.resync = true;
                continue;
            };
            if relative.as_os_str().is_empty() {
                self.resync = true;
                continue;
            }
            if !relative.components().all(|component| match component {
                Component::Normal(name) => name.to_str().is_some_and(is_public_component),
                _ => false,
            }) {
                continue;
            }
            let name = relative
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("");
            if matches!(
                event.kind,
                EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Any | ModifyKind::Metadata(_))
            ) && !is_public_note_name(name)
                && attachment_mime(name).is_none()
                && !is_native_diagram_name(name)
            {
                continue;
            }
            if self.hints.len() >= BATCH_CAPACITY {
                self.resync = true;
                break;
            }
            self.hints.insert(hint_key(&display_path(relative)));
        }
    }

    fn merge(&mut self, batch: Batch) {
        self.resync |= batch.resync;
        for path in batch.hints {
            if self.hints.len() >= BATCH_CAPACITY {
                self.resync = true;
                break;
            }
            self.hints.insert(path);
        }
    }

    fn touches(&self, path: &str) -> bool {
        if self.resync {
            return true;
        }
        let key = hint_key(path);
        let mut path = key.as_str();
        loop {
            if self.hints.contains(path) {
                return true;
            }
            match path.rsplit_once('/') {
                Some((parent, _)) => path = parent,
                None => return false,
            }
        }
    }
}

fn hint_key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

type Snapshot = BTreeMap<String, (String, u64)>;

fn snapshot(notes: &[NoteMeta]) -> Snapshot {
    notes
        .iter()
        .map(|note| {
            (
                note.relative_path.clone(),
                (note.modified_at.clone(), note.size_bytes),
            )
        })
        .collect()
}

pub struct Reconciliation<'a> {
    root: &'a Path,
    previous: &'a mut Snapshot,
    batch: &'a Batch,
    files: Result<Vec<NoteMeta>, String>,
}

impl<'a> Reconciliation<'a> {
    /// Walks the vault before the index lock is taken: on slow mounts (Docker
    /// Desktop over a Windows folder) the walk takes seconds and must not block
    /// saves, moves or creations.
    fn new(root: &'a Path, previous: &'a mut Snapshot, batch: &'a Batch) -> Self {
        let files = match list_linkable_files(root) {
            Err(_)
                if std::fs::symlink_metadata(root)
                    .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound) =>
            {
                Ok(Vec::new())
            }
            files => files,
        };
        Self {
            root,
            previous,
            batch,
            files,
        }
    }

    /// Call while holding the same index lock as CRUD and reindexing. Do not
    /// advance the baseline or publish if the snapshot could not be reconciled.
    pub fn apply(self, indexes: &mut VaultIndexes) -> Result<VaultChanges, String> {
        let files = self.files?;
        let mut current = snapshot(&files);
        // The walk ran unlocked: a path it missed may have been written since.
        // Only report deletions that are still true under the lock.
        let vanished: Vec<String> = self
            .previous
            .keys()
            .filter(|path| !current.contains_key(*path))
            .cloned()
            .collect();
        let mut deleted = Vec::new();
        for path in vanished {
            if self.root.join(&path).symlink_metadata().is_ok() {
                current.insert(path.clone(), self.previous[&path].clone());
            } else {
                deleted.push(path);
            }
        }
        let root_path = display_path(self.root);
        let mut events = Vec::new();
        let mut add = |kind, path: &str| {
            events.push(VaultEvent {
                kind,
                path: path.to_owned(),
                root_path: root_path.clone(),
            });
        };
        for path in &deleted {
            if is_public_note_name(path) {
                indexes.remove(path);
            } else if !is_native_diagram_name(path) {
                indexes.remove_search_entry(path);
            }
            add(VaultEventKind::Delete, path);
        }
        for file in &files {
            let path = &file.relative_path;
            let stamp = &current[path];
            let note = is_public_note_name(path);
            let kind = match self.previous.get(path) {
                None => VaultEventKind::Create,
                Some(previous) if previous != stamp || (note && self.batch.touches(path)) => {
                    VaultEventKind::Update
                }
                Some(_) => continue,
            };
            if is_native_diagram_name(path) {
                // Native diagrams are only reported (sidebar view), never indexed.
            } else if !note {
                indexes.upsert_attachment(file)?;
            } else {
                match read_public_note(self.root, path, MAX_NOTE_BYTES) {
                    Ok(Some(note)) => indexes.upsert(&note),
                    // The snapshot can contain a file removed before this read.
                    Ok(None) => return Err("note_disappeared".into()),
                    // Notes that cannot be indexed have no derived content. A later
                    // valid edit can index them again.
                    Err("note_encoding" | "note_limit" | "note_unreadable") => indexes.remove(path),
                    Err(error) => return Err(error.into()),
                }
            }
            add(kind, path);
        }
        indexes.poll_attachment_text(self.root)?;
        *self.previous = current;
        Ok(VaultChanges {
            events,
            resync: self.batch.resync,
        })
    }
}

enum Signal {
    Notify(Batch),
    Wake,
}

pub struct VaultWatcher {
    stop: Arc<AtomicBool>,
    wake: SyncSender<Signal>,
}

impl Drop for VaultWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        // No join: a retiring worker may be waiting for the current root lock.
        let _ = self.wake.try_send(Signal::Wake);
    }
}

impl VaultWatcher {
    pub fn start(
        root: PathBuf,
        reconciler: impl FnMut(&AtomicBool, Reconciliation<'_>) -> Result<(), String> + Send + 'static,
    ) -> Result<(Self, Vec<NoteMeta>), String> {
        Self::start_with_poll(root, None, reconciler)
    }

    /// `poll` shortens the periodic rescan for mounts whose native events are
    /// silently lost (e.g. Docker Desktop bind mounts of Windows folders).
    pub fn start_with_poll(
        root: PathBuf,
        poll: Option<Duration>,
        mut reconciler: impl FnMut(&AtomicBool, Reconciliation<'_>) -> Result<(), String>
            + Send
            + 'static,
    ) -> Result<(Self, Vec<NoteMeta>), String> {
        let (tx, rx) = mpsc::sync_channel(BATCH_CAPACITY);
        let overflow = Arc::new(AtomicBool::new(false));
        let signal = tx.clone();
        let full = overflow.clone();
        let watched = root.clone();
        let native = notify::RecommendedWatcher::new(
            move |event| {
                let mut event_batch = Batch::default();
                event_batch.add(&watched, event);
                if (!event_batch.hints.is_empty() || event_batch.resync)
                    && matches!(
                        signal.try_send(Signal::Notify(event_batch)),
                        Err(TrySendError::Full(_))
                    )
                {
                    full.store(true, Ordering::Release);
                }
            },
            Config::default().with_follow_symlinks(false),
        )
        .ok()
        .and_then(|mut watcher| {
            watcher.watch(&root, RecursiveMode::Recursive).ok()?;
            Some(watcher)
        });
        if native.is_none() {
            eprintln!("Native vault notifications unavailable; using polling");
        }

        // Register first: any writes racing the baseline or index initialization
        // arrive in the queue. Only open files from a later public snapshot.
        let mut initial = list_linkable_files(&root)?;
        let mut previous = snapshot(&initial);
        initial.retain(|file| is_public_note_name(&file.relative_path));
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        std::thread::Builder::new()
            .name("vault-watcher".into())
            .spawn(move || {
                let _native = native;
                let interval = match (poll, _native.is_some()) {
                    (Some(poll), _) => poll,
                    (None, true) => SANITY_POLL,
                    (None, false) => RETRY,
                };
                let mut batch = Batch::default();
                let mut retry = false;
                while !cancelled.load(Ordering::Acquire) {
                    let mut periodic = false;
                    match rx.recv_timeout(if retry { RETRY } else { interval }) {
                        Ok(Signal::Notify(hints)) => {
                            batch.merge(hints);
                            let deadline = Instant::now() + COALESCE;
                            while !cancelled.load(Ordering::Acquire) {
                                match rx.recv_timeout(
                                    deadline.saturating_duration_since(Instant::now()),
                                ) {
                                    Ok(Signal::Notify(hints)) => batch.merge(hints),
                                    _ => break,
                                }
                                if Instant::now() >= deadline {
                                    break;
                                }
                            }
                        }
                        Ok(Signal::Wake) | Err(RecvTimeoutError::Disconnected) => break,
                        Err(RecvTimeoutError::Timeout) => periodic = true,
                    }
                    if cancelled.load(Ordering::Acquire) {
                        break;
                    }
                    batch.resync |= overflow.swap(false, Ordering::AcqRel);
                    if periodic || retry || batch.resync || !batch.hints.is_empty() {
                        let scan = Reconciliation::new(&root, &mut previous, &batch);
                        let result = reconciler(&cancelled, scan);
                        let failed = result.is_err();
                        if let Err(error) = result {
                            if !retry && !cancelled.load(Ordering::Acquire) {
                                eprintln!("Vault reconciliation failed ({error}); retrying");
                            }
                        }
                        retry = failed;
                        if !retry {
                            batch = Batch::default();
                        }
                    }
                }
            })
            .map_err(|_| "watcher_unavailable".to_string())?;
        Ok((Self { stop, wake: tx }, initial))
    }
}

const HISTORY: usize = 256;

#[derive(Serialize)]
pub struct EventPage {
    pub cursor: u64,
    pub events: Vec<VaultEvent>,
    pub resync: bool,
}

/// One server-wide stream. A too-old/future cursor or a backend gap asks the
/// client to fetch a fresh listing instead of applying a partial event history.
pub struct EventStream {
    history: Mutex<(u64, VecDeque<(u64, VaultEvent)>)>,
    revision: tokio::sync::watch::Sender<u64>,
}

impl Default for EventStream {
    fn default() -> Self {
        // Start close to wall-clock microseconds so cursors from a prior server
        // process normally precede this stream. Still a JSON-safe JS integer.
        let cursor = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_micros() as u64;
        Self {
            history: Mutex::new((cursor, VecDeque::new())),
            revision: tokio::sync::watch::channel(cursor).0,
        }
    }
}

impl EventStream {
    pub fn publish(&self, changes: VaultChanges) {
        let mut history = self.history.lock().unwrap();
        let (cursor, events) = &mut *history;
        if changes.resync {
            *cursor += 1;
            events.clear();
        } else if changes.events.is_empty() {
            return;
        } else {
            for event in changes.events {
                *cursor += 1;
                if events.len() == HISTORY {
                    events.pop_front();
                }
                events.push_back((*cursor, event));
            }
        }
        self.revision.send_replace(*cursor);
    }

    fn page(&self, since: Option<u64>) -> EventPage {
        let history = self.history.lock().unwrap();
        let (cursor, events) = &*history;
        let available = events.front().map_or(*cursor, |(first, _)| first - 1);
        let resync = !since.is_some_and(|since| (available..=*cursor).contains(&since));
        EventPage {
            cursor: *cursor,
            resync,
            events: if resync {
                Vec::new()
            } else {
                events
                    .iter()
                    .filter(|(number, _)| *number > since.unwrap())
                    .map(|(_, event)| event.clone())
                    .collect()
            },
        }
    }

    pub async fn poll(&self, since: Option<u64>) -> EventPage {
        let mut wake = self.revision.subscribe();
        let page = self.page(since);
        if page.resync || !page.events.is_empty() {
            return page;
        }
        let _ = tokio::time::timeout(Duration::from_secs(1), wake.changed()).await;
        self.page(since)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{Flag, RenameMode};
    use std::fs;

    #[test]
    fn reconciles_directory_renames_and_filters_temporary_and_ignored_paths() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        fs::create_dir(root.join("Old")).unwrap();
        fs::create_dir(root.join(".obsidian")).unwrap();
        fs::write(root.join("Old/A.MD"), "- [ ] task").unwrap();
        fs::write(root.join("Old/B.tmp.md"), "- [ ] ignored").unwrap();
        fs::write(root.join(".obsidian/Hidden.md"), "- [ ] ignored").unwrap();
        let mut previous = snapshot(&list_notes(root).unwrap());
        let mut indexes = VaultIndexes::default();
        assert_eq!(indexes.tasks(root).unwrap().task_count(), 1);
        fs::rename(root.join("Old"), root.join("New")).unwrap();
        let mut batch = Batch::default();
        batch.add(
            root,
            Ok(
                Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
                    .add_path(root.join("Old"))
                    .add_path(root.join("New")),
            ),
        );
        for path in ["New/B.tmp.md", ".obsidian/Hidden.md"] {
            batch.add(
                root,
                Ok(Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.join(path))),
            );
        }
        assert_eq!(batch.hints.len(), 2);
        let changes = Reconciliation::new(root, &mut previous, &batch)
            .apply(&mut indexes)
            .unwrap();
        assert!(!changes.resync);
        assert_eq!(
            changes
                .events
                .iter()
                .map(|e| (e.kind, e.path.as_str()))
                .collect::<Vec<_>>(),
            [
                (VaultEventKind::Delete, "Old/A.MD"),
                (VaultEventKind::Create, "New/A.MD")
            ]
        );
        assert_eq!(
            indexes
                .tasks(root)
                .unwrap()
                .notes()
                .next()
                .unwrap()
                .relative_path,
            "New/A.MD"
        );
    }

    #[test]
    fn invalid_batch_reloads_unchanged_metadata() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let public = root.join("A.md");
        fs::write(&public, "- [ ] before").unwrap();
        let mut previous = snapshot(&list_notes(root).unwrap());
        let mut indexes = VaultIndexes::default();
        assert_eq!(indexes.tasks(root).unwrap().task_count(), 1);
        let stamp = fs::metadata(&public).unwrap().modified().unwrap();
        fs::write(&public, "      before").unwrap();
        fs::File::options()
            .write(true)
            .open(&public)
            .unwrap()
            .set_modified(stamp)
            .unwrap();
        let mut batch = Batch::default();
        batch.add(
            root,
            Ok(Event::new(EventKind::Other).set_flag(Flag::Rescan)),
        );
        assert!(batch.resync);
        assert_eq!(previous, snapshot(&list_notes(root).unwrap()));
        let changes = Reconciliation::new(root, &mut previous, &batch)
            .apply(&mut indexes)
            .unwrap();
        assert!(changes.resync);
        assert_eq!(changes.events.len(), 1);
        assert_eq!(changes.events[0].kind, VaultEventKind::Update);
        assert_eq!(indexes.tasks(root).unwrap().task_count(), 0);
    }

    #[test]
    fn unlocked_walk_does_not_report_a_file_restored_before_apply() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let public = root.join("A.md");
        fs::write(&public, "- [ ] task").unwrap();
        let mut previous = snapshot(&list_notes(root).unwrap());
        let mut indexes = VaultIndexes::default();
        assert_eq!(indexes.tasks(root).unwrap().task_count(), 1);
        let batch = Batch::default();
        fs::remove_file(&public).unwrap();
        let scan = Reconciliation::new(root, &mut previous, &batch);
        fs::write(&public, "- [ ] task").unwrap();
        let changes = scan.apply(&mut indexes).unwrap();
        assert!(changes.events.is_empty());
        assert!(previous.contains_key("A.md"));
        assert_eq!(indexes.tasks(root).unwrap().task_count(), 1);
    }

    #[test]
    fn disappearing_note_is_retried_without_advancing_the_snapshot() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let public = root.join("A.md");
        fs::write(&public, "- [ ] task").unwrap();
        // Capture the unlocked walk's result before the file disappears. An empty
        // previous snapshot makes apply read the listed note as a creation.
        let files = list_linkable_files(root).unwrap();
        let mut previous = Snapshot::new();
        let before = previous.clone();
        let mut indexes = VaultIndexes::default();
        let batch = Batch::default();
        let scan = Reconciliation {
            root,
            previous: &mut previous,
            batch: &batch,
            files: Ok(files),
        };
        fs::remove_file(&public).unwrap();

        assert!(matches!(scan.apply(&mut indexes), Err(error) if error == "note_disappeared"));
        assert_eq!(previous, before);

        fs::write(&public, "- [ ] task").unwrap();
        let changes = Reconciliation::new(root, &mut previous, &Batch::default())
            .apply(&mut indexes)
            .unwrap();
        assert_eq!(changes.events.len(), 1);
        assert_eq!(changes.events[0].kind, VaultEventKind::Create);
        assert_eq!(changes.events[0].path, "A.md");
        assert_eq!(indexes.tasks(root).unwrap().task_count(), 1);
    }

    #[test]
    fn native_diagrams_are_reported_without_being_indexed() {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path();
        let mut previous = snapshot(&list_linkable_files(root).unwrap());
        let mut indexes = VaultIndexes::default();
        let scan = |previous: &mut Snapshot, indexes: &mut VaultIndexes, batch: &Batch| {
            Reconciliation::new(root, previous, batch)
                .apply(indexes)
                .unwrap()
                .events
                .into_iter()
                .map(|e| (e.kind, e.path))
                .collect::<Vec<_>>()
        };
        fs::write(root.join("A.excalidraw"), "{}").unwrap();
        fs::write(root.join("B.drawio"), "<mxfile/>").unwrap();
        assert_eq!(
            scan(&mut previous, &mut indexes, &Batch::default()),
            [
                (VaultEventKind::Create, "A.excalidraw".to_owned()),
                (VaultEventKind::Create, "B.drawio".to_owned())
            ]
        );
        // A content write is a hint, not ignored like other non-note files.
        fs::write(root.join("B.drawio"), "<mxfile><diagram/></mxfile>").unwrap();
        let mut batch = Batch::default();
        batch.add(
            root,
            Ok(Event::new(EventKind::Modify(ModifyKind::Data(
                notify::event::DataChange::Content,
            )))
            .add_path(root.join("B.drawio"))),
        );
        assert_eq!(batch.hints.len(), 1);
        assert_eq!(
            scan(&mut previous, &mut indexes, &batch),
            [(VaultEventKind::Update, "B.drawio".to_owned())]
        );
        fs::remove_file(root.join("A.excalidraw")).unwrap();
        assert_eq!(
            scan(&mut previous, &mut indexes, &Batch::default()),
            [(VaultEventKind::Delete, "A.excalidraw".to_owned())]
        );
    }

    #[tokio::test]
    async fn event_cursor_detects_eviction_gaps_and_idle_pages() {
        let stream = EventStream::default();
        let event = VaultEvent {
            kind: VaultEventKind::Create,
            path: "A.md".into(),
            root_path: "/vault".into(),
        };
        let before = stream.poll(None).await;
        assert!(before.resync && before.events.is_empty());
        stream.publish(VaultChanges {
            events: vec![event.clone(); HISTORY + 1],
            resync: false,
        });
        assert!(stream.poll(Some(before.cursor)).await.resync);
        let page = stream.poll(Some(before.cursor + 1)).await;
        assert!(!page.resync);
        assert_eq!(page.events.len(), HISTORY);
        assert!(stream.poll(Some(page.cursor + 1)).await.resync);
        let now = Instant::now();
        let idle = stream.poll(Some(page.cursor)).await;
        assert!(now.elapsed() >= Duration::from_millis(900));
        assert!(!idle.resync && idle.events.is_empty());
        stream.publish(VaultChanges {
            events: vec![],
            resync: true,
        });
        stream.publish(VaultChanges {
            events: vec![event],
            resync: false,
        });
        let gap = stream.poll(Some(page.cursor)).await;
        assert!(gap.resync && gap.cursor > page.cursor && gap.events.is_empty());
    }
}
